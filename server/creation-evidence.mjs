// Companion-only evidence, independent of the 1..5 public stage numbers.
import fs from "node:fs";
import path from "node:path";
import {createHash, randomUUID} from "node:crypto";
import {CHECKPOINT_DIR} from "./creation-v2.mjs";

function present(root, rel, directory = false) {
  if (!rel || path.isAbsolute(rel) || /(^|\/)\.\.(\/|$)|\\/.test(rel)) return false;
  const full = path.join(root, rel);
  try {
    if (fs.realpathSync(full) !== path.join(fs.realpathSync(root),rel)) return false;
    const st = fs.statSync(full);
    return directory ? st.isDirectory() : st.isFile();
  } catch { return false; }
}
function files(root,dir){
  return present(root, dir,true) ? fs.readdirSync(path.join(root,dir)).sort().filter(n=>!n.startsWith(".")) : [];
}
const digest = buf => createHash("sha256").update(buf).digest("hex");
function pin(root, rel, expected) {
  if (!present(root,rel)) return null;
  const dir = path.join(root,CHECKPOINT_DIR);
  fs.mkdirSync(dir,{recursive:true});
  if(!present(root,CHECKPOINT_DIR,true)) return null;
  const buf=fs.readFileSync(path.join(root,rel)),hash=digest(buf);
  if(expected && expected!==hash)return null;
  const file=hash+path.extname(rel).toLowerCase();
  const dest=path.join(dir,file);
  if (!fs.existsSync(dest)) {
    const temp=dest+"."+randomUUID()+".tmp";
    fs.writeFileSync(temp,buf,{flag:"wx"});
    fs.renameSync(temp,dest);
  }
  return {hash,relPath:CHECKPOINT_DIR+"/"+file};
}

// Keep the framing choices that were visible in Create. No memory entries,
// project paths, inferred views, generated reviews or provider text.
export function creationIntake(root){
  if(!present(root,"reference-intent.json"))return;
  let intent;
  try{intent=JSON.parse(fs.readFileSync(path.join(root,"reference-intent.json"),"utf8"))}
  catch{return}
  if(intent?.schema!=="bluedraft.brief.v1")return;
  const refs=Array.isArray(intent.references)?intent.references:[];
  const short=(s,n=85)=>typeof s==="string"?s.replace(/\s+/g," ").trim().slice(0,n):"";
  const seen=new Set();
  const views=refs.slice(0,4).flatMap(ref=>{
    if(typeof ref?.file!=="string"||typeof ref.sha256!=="string"||!/^([^./\\\x00-\x1f][^/\\\x00-\x1f]*)\.(png|jpe?g|webp)$/i.test(ref.file)||
      !/^[a-f0-9]{64}$/.test(ref.sha256)||seen.has(ref.sha256))return [];
    seen.add(ref.sha256);
    return [{file:ref.file,hash:ref.sha256,label:short(ref.subject),view:short(ref.view)}];
  });
  const idea=short(intent.intake?.idea,1400);
  if(!idea&&!views.length)return;
  const scope={};
  for(const key of ["detail","photoTarget","motion","movingParts","finish","purpose","scale","measurement","unit"]){
    const value=short(intent.designScope?.[key],key==="movingParts"?210:64);
    if(value)scope[key]=value;
  }
  if(Number.isFinite(intent.designScope?.length))scope.length=intent.designScope.length;
  return {idea,views,scope};
}

export function creationEvidence(root, stage) {
  const names=files(root,"refs").filter(n=>/\.(png|jpe?g|webp)$/i.test(n));
  let manifest;
  if(present(root,"photo_inventory.json")){
    try { manifest=JSON.parse(fs.readFileSync(path.join(root,"photo_inventory.json"),"utf8")); } catch { /* file in progress */ }
  }
  const intake=stage===1?creationIntake(root):undefined;
  const photo=names.find(n=>"refs/"+n===manifest?.source_photo)||names.find(n=>/hero/i.test(n))||names[0];
  // Never plot a crop on an unrelated image.
  const source=stage===1 && photo ? pin(root,"refs/"+photo) : null;
  if(intake) {
    intake.views=intake.views.flatMap(({file,hash,label,view})=>{
      const rel="refs/"+file;
      if(!names.includes(file)||!present(root,rel)||fs.statSync(path.join(root,rel)).size>16*1024*1024)return [];
      const pinned=photo===file?source:pin(root,rel,hash);
      return pinned?.hash===hash?[{label,view,...pinned}]:[];
    });
  }
  const inventory=source && manifest?.source_photo==="refs/"+photo ? pin(root,"photo_inventory.json") : null;
  const camera=stage===1 && photo ? pin(root,"review.json") : null;
  const locations=new Map();
  for(const dir of ["plates","materials"])for(const name of files(root,dir)){
    const rel=dir+"/"+name+"/albedo.png";
    if(present(root,rel))locations.set(name,rel);
  }
  const plates=[...locations.keys()];
  const decals=files(root,"decals").filter(n=>/\.(png|webp|jpg)$/i.test(n)&&present(root,"decals/"+n));
  if (!plates.length&&!decals.length&&!source&&!camera&&!intake) return undefined;
  // Only the plate previews need separate images. Actual normal, ORM and
  // printed surface layers are retained by the baked checkpoint.
  const swatches=stage===1||stage===5?plates.slice(0,12).flatMap(name=>{
    const rel=locations.get(name);
    if(fs.statSync(path.join(root,rel)).size>8*1024*1024)return [];
    const file=pin(root,rel);
    return file?[{name,...file}]:[];
  }):undefined;
  return {source,inventory,camera,plates,decals,swatches,intake};
}

// Companion preflights use an isolated, immutable source copy. Fingerprint
// plain numeric assignments in [vars] separately from the unchanged program.
// For nested sources, strings spanning lines or ambiguous assignments abstain.
export function solveTemplate(source) {
  if (typeof source!=="string" || /sub_blueprint|sub_glb|"""|\x27{3}/.test(source)) return;
  let vars = false;
  const template=source.split(/\r?\n/).map(line=>{
    if (/^\s*\[/.test(line)) vars=/^\s*\[vars\]\s*(?:#.*)?$/.test(line);
    return vars ? line.replace(/^(\s*[\w-]+\s*=\s*)[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(\s*(?:#.*)?)$/, "$1<numeric>$2") : line;
  });
  return createHash("sha256").update(JSON.stringify(template)).digest("hex");
}

export async function recordBuildStream(dir,run,scratch,input,write) {
  const {createInterface}=await import("node:readline");
  const steps=new Map([
    ["solve",[2,"Blueprint solved"]],
    ["shell",[3,"Root geometry compiled"]],
    ["assembly",[3,"Assembly ready"]],
    ["materials",[4,"Material maps baked"]],
    ["lighting",[4,"Studio lighting preview available"]],
  ]);
  for await (const line of createInterface({input,crlfDelay:Infinity})) {
    const {phase,state,source,at,engine,checks,templateHash}=JSON.parse(line);
    const step=steps.get(phase);
    if(!step || path.basename(source)!==source || !/\.(glb|json)$/i.test(source) ||
       !Number.isSafeInteger(at)) throw Error("Invalid build milestone");
    const preview=phase==="lighting";
    if(!preview && !present(scratch,source)) throw Error("Missing build snapshot");
    write(dir,{runId:run,requireRun:true,stage:step[0],phase,status:"running",
      producer:"bluedraft-core",capturedAt:new Date(at).toISOString(),
      engine, templateHash:phase==="solve" ? templateHash : undefined, constraintHashes:phase==="solve" ? checks : undefined,
      message:state==="rejected" ? "Constraint check failed" : step[1]+(state==="cached"?" · cached":""),
      checkpointFile:preview?undefined:path.join(scratch,source),checkpointRole:phase});
  }
}

// Validate the immutable file as well as the event. A restored directory can
// have the original log and a different or missing checkpoint on disk.
export function confirmedCreationPoint(root,live,point,units){
  const event=live?.events?.at?.(-1),artifact=event?.artifact;
  if(!point?.runId || point.runId!==live?.runId || event?.runId!==point.runId ||
    !Number.isSafeInteger(point.seq)||point.seq!==event.seq||!["paused","done"].includes(event.status)||
    point.units!==units||!["mm","cm","m","in"].includes(units)||typeof point.hash!=="string"||
    !/^[a-f0-9]{64}$/.test(point.hash)||point.hash!==artifact?.hash)return false;
  const rel=artifact.relPath;
  if(![16,64].some(n=>rel===CHECKPOINT_DIR+"/"+point.hash.slice(0,n)+".glb")||!present(root,rel))return false;
  try{
    const file=path.join(root,rel),st=fs.lstatSync(file);
    return st.nlink===1&&st.size>0&&st.size<=256*1024*1024&&digest(fs.readFileSync(file))===point.hash;
  }catch{return false}
}
