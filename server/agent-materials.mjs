// Host-owned material operations. The provider selects presets and crop regions,
// never an executable, a source path or an MCP method.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createHash} from "node:crypto";
import {shaderCatalog,shaderPlan} from "@bluedraft/brain/shaders.mjs";
import {readRefImage} from "./agent-inputs.mjs";
import {localFile,put} from "./agent-source.mjs";
import {runTool} from "./build-input.mjs";

export const presets=["breccia","breccia-cut","ink-velvet","ash-glaze","riverbed","old-brass","selvedge","honey-oak","weathered-flagstone","leaf-fall"];
const sha=b=>createHash("sha256").update(b).digest("hex");
const recipeFile="studio.surfaces.json";
const mapNames=["albedo.png","normal.png","orm.png"];
const binary=()=>{
  for(const dir of (process.env.PATH||"").split(path.delimiter)){
    if(!path.isAbsolute(dir))continue;
    const file=path.join(dir,"bluedraft-material");
    try{fs.accessSync(file,fs.constants.X_OK);if(fs.statSync(file).isFile())return file}catch{}
  }
};
export function materialContext(brief){
  return {suggestions:shaderPlan({query:brief}).map(({id,title,description})=>({id,title,description})),
    shaderGains:shaderCatalog.filter(s=>s.domain==="surface").map(s=>s.id),platePresets:binary()?presets:[]};
}

// Keep the native adapter small. Only bundled recipe IDs can enter the
// renderer, and the temporary MCP output root is never the live project.
export async function materialRecipe(preset,signal){
  if(!presets.includes(preset))throw Error("Unknown procedural preset.");
  return maps(preset,0,signal,true);
}
export async function maps(preset,seed,signal,describe=false,bin=binary(),execute=runTool){
  if(!presets.includes(preset)||!Number.isSafeInteger(seed)||seed<0||seed>2147483647)throw Error("Unknown material preset or seed.");
  if(!bin)throw Error("No bluedraft-material helper. Remove the plate and use a Baker finish.");
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"bd-plate-"));
  try{
    const calls=describe?[["material_recipe",{preset}]]:[["material_render",{preset,seed,output:"plate",res:512,samples:4}],
      ["material_audit",{bundle:"plate"}],["material_verify",{bundle:"plate",reproduce:false}]];
    const input=[{id:1,method:"initialize",params:{protocolVersion:"2024-11-05",capabilities:{},clientInfo:{name:"Companion",version:"1"}}},
      {method:"notifications/initialized"},...calls.map(([name,args],i)=>({id:i+2,method:"tools/call",params:{name,arguments:args}}))]
      .map(m=>JSON.stringify({jsonrpc:"2.0",...m})).join("\n")+"\n";
    const raw=await execute(bin,["mcp","--root",tmp,"--max-res","512","--max-samples","4"],tmp,signal,input,60000,{PATH:"/usr/bin:/bin",RAYON_NUM_THREADS:"4"});
    const replies=raw.trim().split("\n").map(s=>JSON.parse(s));
    for(const [i,[name]] of calls.entries()){
      const r=replies.find(p=>p.id===i+2);
      const msg=r?.result?.content?.find(c=>c.type==="text")?.text;
      if(!msg||r.result.isError||r.error)throw Error(name+" failed: "+String(msg||"no response").slice(0,220));
      const data=JSON.parse(msg);
      if(describe)return data;
      if(data.consistent===false||data.ok===false||data.passed===false)throw Error("Plate verification failed.");
    }
    return mapNames.map(n=>fs.readFileSync(localFile(tmp,"plate/"+n)));
  }finally{fs.rmSync(tmp,{recursive:true,force:true})}
}

export async function photoDecal(bytes,box,shape){
  const {default:sharp}=await import("sharp");
  const {data,info}=await sharp(bytes,{limitInputPixels:24000000}).rotate().toColourspace("srgb").ensureAlpha().raw().toBuffer({resolveWithObject:true});
  const [x,y,u,v]=box.map((n,i)=>Math.round(n*(i%2?info.height:info.width)));
  if(u-x<8||v-y<8)throw Error("Use a larger photo region.");
  const rgba=await sharp(data,{raw:info}).extract({left:x,top:y,width:u-x,height:v-y}).resize(768,768,{fit:"fill"}).raw().toBuffer();
  // Soft alpha only at the outer boundary. No colour reconstruction.
  for(let j=0;j<768;j++)for(let i=0;i<768;i++){
    const dx=Math.abs(i-383.5),dy=Math.abs(j-383.5);
    const r=shape==="circle"?Math.hypot(dx,dy):Math.max(dx,dy);
    const k=(j*768+i)*4+3;
    rgba[k]=Math.round(rgba[k]*Math.min(1,Math.max(0,(384-r)/6)));
  }
  return sharp(rgba,{raw:{width:768,height:768,channels:4}}).png().toBuffer();
}
function validate(target,spec,photos){
  if(!spec||typeof spec!=="object"||Array.isArray(spec))throw Error("Use an object per surface.");
  if(/^materials\/[a-zA-Z0-9_-]{1,64}$/.test(target)){
    const {preset,seed=11}=spec;
    if(!presets.includes(preset)||!Number.isInteger(seed)||seed<0||seed>2147483647)throw Error("Choose a listed plate preset and optional positive integer seed.");
    return {preset,seed};
  }
  if(!/^decals\/[a-zA-Z0-9_-]{1,64}\.png$/.test(target))throw Error("Use materials/id or decals/id.png for surfaces.");
  const {photo,crop,shape="rect"}=spec;
  if(!Number.isInteger(photo)||photo<1||photo>photos.length||!["circle","rect"].includes(shape)||
    !Array.isArray(crop)||crop.length!==4||!crop.every(n=>Number.isFinite(n)&&n>=0&&n<=1)||crop[0]>=crop[2]||crop[1]>=crop[3])
    throw Error("Specify an attached photo number starting at 1, normalized crop [left,top,right,bottom] and rect or circle.");
  return {photo,crop,shape};
}

export async function surfaces(job,patch,signal){
  const {work,request}=job,photos=request.photos||[],file=localFile(work,recipeFile);
  const prior=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,"utf8")):{};
  if(patch!=null&&(!patch||Array.isArray(patch)||typeof patch!=="object"))throw Error("Use a surfaces object.");
  const plan={...prior,...patch};
  if(Object.keys(plan).length>12)throw Error("Use at most 12 surfaces.");
  const next=Object.create(null), outputs=[], updates=[];
  for(const [target,spec] of Object.entries(plan)){
    if(spec===null)continue;
    // Imported stamps contain only the painted pixels. The full reference
    // is not necessary to keep a print on a subsequent iteration. A model
    // can replace or delete it but cannot supply a path to a new file.
    if(!Object.hasOwn(patch||{},target) && spec?.stamp===true) {
      if(!/^decals\/[a-zA-Z0-9_-]{1,64}\.png$/.test(target) || job.generatedArt?.includes(target) ||
         !spec.hashes?.[0] || sha(fs.readFileSync(localFile(work,target)))!==spec.hashes[0])
        throw Error("The saved print changed. Replace or remove "+target);
      next[target]={stamp:true,hashes:[spec.hashes[0]]};
      outputs.push(target);
      continue;
    }
    const clean=validate(target,spec,photos);
    const paths=clean.preset?mapNames.map(n=>target+"/"+n):[target];
    const files=paths.map(n=>localFile(work,n));
    if(paths.some(n=>job.generatedArt?.includes(n)))throw Error("Use either art or surfaces for "+target);
    const bytes=clean.photo?readRefImage(work,photos[clean.photo-1]).data:null;
    if(bytes)clean.sourceHash=sha(bytes);
    const previous=prior[target];
    if(bytes && !Object.hasOwn(patch||{},target) && previous?.sourceHash!==clean.sourceHash)
      throw Error("Reference changed. Confirm the photo and crop for "+target);
    const cached=previous?.key===sha(JSON.stringify(clean))&&files.every((f,i)=>fs.existsSync(f)&&sha(fs.readFileSync(f))===previous.hashes?.[i]);
    const buffers=cached?null:bytes?[await photoDecal(bytes,clean.crop,clean.shape)]:await maps(clean.preset,clean.seed,signal);
    if(buffers)for(const [i,b] of buffers.entries())updates.push([paths[i],b]);
    outputs.push(...paths);
    next[target]={...clean,key:sha(JSON.stringify(clean)),hashes:buffers?buffers.map(sha):previous.hashes};
  }
  signal.throwIfAborted();
  for(const [name,buf] of updates){
    const f=localFile(work,name);
    fs.mkdirSync(path.dirname(f),{recursive:true});
    fs.writeFileSync(f,buf,{mode:0o600});
  }
  if(outputs.length||fs.existsSync(file))put(work,recipeFile,JSON.stringify(next,null,2));
  if(outputs.length)job.audit.push({tool:"materials",turn:job.turn,targets:Object.keys(next),updated:updates.length});
  return outputs;
}
