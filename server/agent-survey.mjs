import fs from "node:fs";
import {createHash} from "node:crypto";
import {projectLook,lookFile} from "@bluedraft/brain/shaders.mjs";
import {readRefImage} from "./agent-inputs.mjs";
import {localFile,put,checkSource} from "./agent-source.mjs";

// verify_tex.rs default material bounds, before project overrides.
export const calibration = {"matte_polymer":[[0.03,0.92],[0.3,0.95],[0.0,0.2]],
  "glossy_polymer":[[0.03,0.96],[0.04,0.42],[0.0,0.2]],
  "anodized_metal":[[0.04,0.92],[0.16,0.65],[0.45,1.0]],
  "brushed_steel":[[0.12,0.96],[0.08,0.55],[0.65,1.0]],
  "dark_rubber":[[0.01,0.3],[0.48,0.98],[0.0,0.1]],
  "pcb_fr4":[[0.02,0.55],[0.25,0.85],[0.0,0.45]],
  "battery_cell":[[0.1,0.92],[0.18,0.72],[0.2,1.0]],
  "copper_gold":[[0.2,0.98],[0.05,0.48],[0.75,1.0]],
  "glass_optic":[[0.02,1.0],[0.0,0.28],[0.0,0.25]],
  "emissive_led":[[0.1,1.0],[0.0,0.8],[0.0,0.3]],
  "team_paint":[[0.15,0.85],[0.25,0.85],[0.0,0.45]],
  "concrete_stone":[[0.06,0.8],[0.65,1.0],[0.0,0.08]]};
export const bounds={order:["linear luma","roughness","metallic"],calibration,
  guidance:"Observed photo values include lighting. Do not equate darkness with metal. Use a documented calibration proxy when needed. Emissive LED requires emission. Prefer machined_clean with grain none for polished surfaces, soft_touch for matte. Use atlas_groups for independent scales. plate.albedo_mode blend preserves plate hue, grain_multiply preserves base hue. Set rough_blend and normal_scale intentionally."};
const linear=Array.from({length:256},(_,i)=>i/255<=.04045?i/3294.6:((i/255+.055)/1.055)**2.4);
// Per-job only. A cache hit still checks permission and current reference
// bytes. Never put decoded pixels or samples in a cross-owner cache.
const studies=new WeakMap();
export async function samplePhoto(job,{photo,crop=[0,0,1,1],grid=1},onStudy){
  const {photos}=job.request;
  if(!Number.isInteger(photo)||photo<1||photo>photos.length||!Number.isInteger(grid)||grid<1||grid>4||
    !Array.isArray(crop)||crop.length!==4||crop.some(n=>!Number.isFinite(n)||n<0||n>1)||
    crop[0]>=crop[2]||crop[1]>=crop[3])throw Error("Use an attached photo, normalized crop and grid 1–4.");
  const {default:sharp}=await import("sharp");
  const bytes=readRefImage(job.work,photos[photo-1]).data;
  const hash=createHash("sha256").update(bytes).digest("hex");
  const key=JSON.stringify(["photo-sample-v1",sharp.versions?.sharp,hash,crop,grid]);
  const cache=studies.get(job)||new Map();
  const hit=cache.get(key);
  if(hit){
    if(onStudy&&hit.study)onStudy(structuredClone(hit.study));
    return {...structuredClone(hit.result),photo};
  }
  const {data,info:{width:w,height:h}}=await sharp(bytes,{limitInputPixels:24000000})
    .rotate().toColourspace("srgb").ensureAlpha().raw().toBuffer({resolveWithObject:true});
  const [l,t,r,b]=crop.map((n,i)=>Math.round(n*(i%2?h:w)));
  if(Math.min(r-l,b-t)<4*grid)throw Error("Sample a larger area.");
  const step=Math.max(1,Math.floor(Math.sqrt((r-l)*(b-t)/32768)));
  const cells=Array.from({length:grid**2},()=>[[],[],[],[],[]]);
  for(let y=t;y<b;y+=step)for(let x=l;x<r;x+=step){
    const k=(w*y+x)*4;
    if(data[k+3]<192)continue;
    const c=cells[Math.floor((y-t)*grid/(b-t))*grid+Math.floor((x-l)*grid/(r-l))];
    for(let i=0;i<3;i++)c[i].push(data[k+i]);
    c[3].push(.2126*linear[data[k]]+.7152*linear[data[k+1]]+.0722*linear[data[k+2]]);
    if(x>l&&data[k-1]>=192)c[4].push(Math.abs(data[k+1]-data[k-3]));
  }
  const summary=cells.map(c=>{
    if(!c[0].length)return null;
    const q=c.map(values=>{
      values.sort((a,b)=>a-b);
      return [.1,.5,.9].map(f=>Number(values[Math.floor(values.length*f)]?.toFixed(4))||0);
    });
    return {rgb:q.slice(0,3),linearLuma:q[3],adjacentGreenDelta:q[4],samples:c[0].length,
      lumaOnly:Object.keys(calibration).filter(k=>calibration[k][0][0]<=q[3][1]&&q[3][1]<=calibration[k][0][1])};
  });
  // Link these local samples to exactly the bytes used for the initial survey.
  // Never put file names, digests or public activity into the model's input.
  const study=grid===3&&crop.join(",")==="0,0,1,1"?{hash,median:summary.map(c=>c?c.rgb.map(ch=>ch[1]):null)}:null;
  const result={photo,crop,grid,order:"row-major, p10/p50/p90 per channel. Scene lighting included. Not intrinsic albedo.",cells:summary};
  if(cache.size>=12)cache.delete(cache.keys().next().value);
  cache.set(key,structuredClone({study,result}));
  studies.set(job,cache);
  if(onStudy&&study)onStudy(study);
  return result;
}

export function setLook(job,input){
  const validated=projectLook(input);
  if(!validated)throw Error("Use look {version:1, enabled:boolean, gains:{surfaceId:0..1}}.");
  fs.writeFileSync(localFile(job.work,lookFile),JSON.stringify(validated,null,2)+"\n",{mode:0o600});
  job.audit.push({tool:"brain.look",turn:job.turn,look:validated});
}

// Limit this operation to Companion-generated parts. Do not parse or
// regenerate arbitrary user TOML, or accept edits to any other field.
export function calibrate(job,classes){
  const file="studio.model.json";
  const meta=JSON.parse(fs.readFileSync(localFile(job.work,file),"utf8"));
  if(meta.manual||!classes||Array.isArray(classes)||typeof classes!=="object")throw Error("Use calibration on measured parts.");
  let bp=fs.readFileSync(localFile(job.work,job.root),"utf8");
  meta.parts??={};
  for(const [id,name] of Object.entries(classes)){
    if(!/^[A-Za-z][A-Za-z0-9_]*$/.test(id)||id==="constructor"||id==="prototype"||typeof name!=="string"||!Object.hasOwn(calibration,name))
      throw Error("Choose an existing part ID and listed calibration class.");
    const marker='[[parts]]\nid = '+JSON.stringify(id)+'\n';
    const pieces=bp.split(marker);
    if(pieces.length!==2||!/^(?:[^\n]*\n){4}material_class = "[a-z0-9_]+"\n/.test(pieces[1]))throw Error("No measured calibration for "+id);
    bp=pieces[0]+marker+pieces[1].replace(/^(material_class = )"[a-z0-9_]+"$/m,'$1"'+name+'"');
    meta.parts[id]={...meta.parts[id],material_class:name};
  }
  const json=JSON.stringify(meta,null,2);
  checkSource(job.root,bp);checkSource(file,json);
  put(job.work,job.root,bp);put(job.work,file,json);
  job.audit.push({tool:"calibration",turn:job.turn,classes});
}

// A compact, spatially registered observation. Preserve occupied cells,
// colour and two independent scales of relief or ink. The mask is supplied
// by a depth-tested mesh or a private signed photo segmentation. No crop
// rectangle, text description or artist-selected colour proves visibility.
export const gridSide=24;
export function regionProfile(width,height,rect,read){
  const [l,t,r,b]=rect;
  if(![l,t,r,b].every(Number.isInteger)||l<0||t<0||r>width||b>height||r-l<12||b-t<12)return null;
  const cells=gridSide**2,points=new Uint32Array(cells);
  const accum=new Float64Array(cells*6);
  const last=new Array(r-l);
  let samples=0;
  const step=Math.max(1,Math.floor(Math.sqrt((r-l)*(b-t)/100000)));
  for(let y=t;y<b;y+=step){
    let left;
    for(let x=l;x<r;x+=step){
      const p=read(x,y);
      const top=last[x-l];
      last[x-l]=p;
      if(!p){left=null;continue}
      const c=Math.floor((y-t)*gridSide/(b-t))*gridSide+Math.floor((x-l)*gridSide/(r-l)),k=c*6;
      samples++;points[c]++;
      for(let i=0;i<3;i++)accum[k+i]+=p[i];
      for(const other of [left,top])if(other){
        accum[k+3]+=Math.max(...[0,1,2].map(i=>Math.abs(p[i]-other[i])));
        accum[k+4]++;
      }
      accum[k+5]+=p[3]||0;
      left=p;
    }
  }
  const data=Buffer.alloc(cells*6);
  let occupied=0;
  for(let i=0;i<cells;i++){
    const count=points[i],k=i*6;
    if(!count)continue;
    occupied++;
    data[k]=255;
    for(let j=0;j<3;j++)data[k+j+1]=Math.round(accum[k+j]/count);
    data[k+4]=Math.min(255,Math.round(accum[k+3]/Math.max(1,accum[k+4])));
    data[k+5]=Math.min(255,Math.round(accum[k+5]/count));
  }
  return {samples,occupied,profile:data.toString("base64")};
}

export async function registeredPhoto(job){
  const labels=job.brainVision,plan=job.brainPlan;
  if(!labels||!plan||labels.planDigest!==plan.plan_digest||labels.rgbHash!==plan.source_digest||
      !labels.ids||labels.ids.length!==labels.width*labels.height)return null;
  const first=job.request.photos?.[0];
  if(!first)return null;
  const {data}=readRefImage(job.work,first);
  const {default:sharp}=await import("sharp");
  const {data:rgb,info}=await sharp(data,{limitInputPixels:16777216,failOn:"warning"})
    .toColourspace("srgb").raw().toBuffer({resolveWithObject:true});
  const {width,height,ids}=labels;
  if(info.width!==width||info.height!==height||info.channels!==3||
     createHash("sha256").update(rgb).digest("hex")!==labels.rgbHash)return null;
  // The decomposition uses a full-frame integer label map. Recompute bounds
  // from its actual pixels so off-centre subjects and holes remain registered.
  const boxes=new Map();
  for(let i=0;i<ids.length;i++)if(ids[i]){
    const a=boxes.get(ids[i])||[width,height,0,0];
    const x=i%width,y=Math.floor(i/width);
    a[0]=Math.min(x,a[0]);a[1]=Math.min(y,a[1]);
    a[2]=Math.max(x+1,a[2]);a[3]=Math.max(y+1,a[3]);
    boxes.set(ids[i],a);
  }
  const label=id=>Number(/^(?:mark_)?part_([1-9][0-9]*)$/.exec(id)?.[1]);
  const maskHash=createHash("sha256").update(Buffer.from(ids.buffer,ids.byteOffset,ids.byteLength)).digest("hex");
  function observe(entity){
    const main=label(entity.id),box=boxes.get(main);
    if(!box)return null;
    const marks=(entity.surface_marks||[]).map(m=>({id:m.id,label:label(m.id)}));
    const all=new Set([main,...marks.map(m=>m.label)]);
    function sample(labels,rect){
      return regionProfile(width,height,rect,(x,y)=>{
        const i=y*width+x;
        return labels.has(ids[i])?[rgb[i*3],rgb[i*3+1],rgb[i*3+2]]:null;
      });
    }
    return {box,main:sample(all,box),marks:marks.map(m=>{
      const rect=boxes.get(m.label);
      if(!rect||rect[0]<box[0]||rect[1]<box[1]||rect[2]>box[2]||rect[3]>box[3])return {id:m.id};
      return {id:m.id,region:rect.map((v,i)=>(v-box[i%2])/(box[i%2+2]-box[i%2])),ref:sample(new Set([m.label]),rect)};
    })};
  }
  return {maskHash,observe};
}
