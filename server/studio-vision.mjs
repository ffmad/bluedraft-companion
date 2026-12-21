// Studio's private measurement boundary. Nothing from the provider or an
// HTTP payload can assert a successful check or supply a measurement path.
import {bindPreview} from "./repair-scope.mjs";
import {diagnosePreview} from "./diagnosis.mjs";
import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import {assessCandidate,resolveTargets} from "@bluedraft/brain/continuous-correction.mjs";
import {lookFile,projectLook} from "@bluedraft/brain/shaders.mjs";
import {readSources,localFile} from "./agent-source.mjs";
import {readRefImage} from "./agent-inputs.mjs";
import {samplePhoto,registeredPhoto} from "./agent-survey.mjs";
import {printPlan} from "./studio-prints.mjs";
import {probeIdentity} from "./source-probe.mjs";
import {inspectModel} from "./studio-vision-render.mjs";

const sha=value=>createHash("sha256").update(value).digest("hex");
const files=["blueprint.json","verify_geo.json","verify_mech.json","verify_tex.json","verify_geo_final.json"];
const bytes=(work,file)=>fs.readFileSync(localFile(work,file));
function read(work,file){
  try{return JSON.parse(bytes(work,file))}catch{return null}
}

export function beginVerification(work){
  return Object.fromEntries(files.map(file=>{
    const stat=fs.lstatSync(localFile(work,file),{bigint:true,throwIfNoEntry:false});
    return [file,stat?.isFile()?[stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(":"):null];
  }));
}

// Snapshot actual bytes immediately after this successful build attempt.
// Paths, timestamps or a model-provided "passed" alone are insufficient.
export function endVerification(work,before,beforeSolve=before){
  const after=beginVerification(work);
  const hashes={};
  for(const file of files){
    const start=file==="blueprint.json"?beforeSolve:before;
    if(after[file]&&after[file]!==start?.[file])hashes[file]=sha(bytes(work,file));
  }
  return {hashes,source:sourceHash(work),claySource:claySourceHash(work)};
}
const finishOnlySource=/^(?:(?:(?:sub|parts|children|rooms|source)\/)*bake_config\.json|studio\.(?:art|surfaces)\.json)$/;
export function sourceHash(work){
  const sources=readSources(work);
  for(const file of [lookFile,"evidence.json"])if(fs.existsSync(localFile(work,file)))sources[file]=sha(bytes(work,file));
  for(const dir of ["decals","materials"]){
    const base=path.join(work,dir);
    if(!fs.lstatSync(base,{throwIfNoEntry:false})?.isDirectory())continue;
    for(const rel of fs.readdirSync(base,{recursive:true}).sort()){
      if(typeof rel!=="string"||!/\.png$/i.test(rel))continue;
      const key=dir+"/"+rel.replace(/\\/g,"/");
      const file=localFile(work,key);
      if(fs.lstatSync(file,{throwIfNoEntry:false})?.isFile())sources[key]=sha(fs.readFileSync(file));
    }
  }
  return sha(JSON.stringify(sources));
}
export function claySourceHash(work){
  const sources={};
  for(const [rel,text] of Object.entries(readSources(work)))if(!finishOnlySource.test(rel))sources[rel]=text;
  if(fs.existsSync(localFile(work,"evidence.json")))sources["evidence.json"]=sha(bytes(work,"evidence.json"));
  return sha(JSON.stringify(sources));
}
function freshReport(work,file,proof,expected,bp,missing){
  const report=read(work,file);
  if(!report||!proof.reportHashes[file]||sha(bytes(work,file))!==proof.reportHashes[file]||
      !expected||report.glb_sha256!==expected||!bp.spec_hash||report.spec_hash!==bp.spec_hash||
      report.units!==bp.units||report.blueprint_name!==bp.name){
    missing.push("current "+file);return null;
  }
  return report;
}

export function printEvidence(job,bp,recipe,missing){
  const staged=read(job.work,"studio.surfaces.json")||{};
  return printPlan(recipe,bp).map(p=>{
    try{
      if(!/^(?:decals|materials)\/[\w-]+(?:\/[\w-]+)?\.png$/.test(p.map))throw Error();
      const data=bytes(job.work,p.map),source=sha(data);
      const stamp=staged[p.map];
      if(stamp?.hashes?.[0]&&source!==stamp.hashes[0])throw Error();
      if(stamp?.photo&&sha(readRefImage(job.work,job.request.photos[stamp.photo-1]).data)!==stamp.sourceHash)throw Error();
      return {...p,source,bytes:data};
    }catch{
      missing.push("print source · "+p.id);
      return p;
    }
  });
}

async function details(job,result,phase,missing){
  const cameras=[],views=[];
  for(const {id,rel,image} of result.details||[]){
    try{
      if(!/^refs\/agent-detail-(?:clay|finish)-\d+\.png$/.test(rel)||job.request.photos?.includes(rel))throw Error();
      const pose=job.audit.findLast(x=>x.tool==="detail"&&x.phase===phase&&x.model===result.hash&&x.id===id&&x.image===image);
      if(!pose||sha(readRefImage(job.work,rel).data)!==image)throw Error();
      const pair=Array.isArray(job.focus)&&job.focus.find(v=>v?.part===id);
      const paired=phase==="finish"&&pair?.photo&&pair?.crop&&pair?.renderCrop;
      const crop=paired?pair.renderCrop:[.25,.25,.75,.75];
      // Requested crops supplement the independent geometric samples. They
      // never supply a trusted target, visibility mask, or repair criterion.
      const render=(await samplePhoto({work:job.work,request:{photos:[rel]}},{photo:1,crop})).cells[0];
      const ref=paired?(await samplePhoto(job,{photo:pair.photo,crop:pair.crop})).cells[0]:null;
      cameras.push({id,image,eye:pose.eye,target:pose.target});
      views.push({id,camera:[pose.eye,pose.target,crop],region:paired?[pair.photo,pair.crop]:null,ref,render});
    }catch{missing.push("detail · "+id)}
  }
  return {cameras,views};
}

// Always allow an exploratory preview. Incomplete evidence is visible to
// reviewers, disables automatic targets and cannot replace verified controls.
export async function measurePreview(job,phase,result,prior=job.correctionBaseline||null,approved=null){
  const {work}=job,bp=read(work,"blueprint.json");
  if(!bp||!Array.isArray(bp.parts))return null;
  const missing=[],finish=phase==="finish",plan=job.brainPlan;
  const proof={reportHashes:result.verification?.hashes||{},model:result.hash,source:sourceHash(work),
    claySource:claySourceHash(work),plan:plan?.plan_digest||null,refs:[],raw:null,overview:null};
  if(result.verification?.source!==proof.source||
     (result.verification?.claySource&&result.verification.claySource!==proof.claySource))missing.push("unchanged build sources");
  if(sha(bytes(work,"blueprint.json"))!==proof.reportHashes["blueprint.json"])missing.push("current blueprint");
  const look=projectLook(read(work,lookFile));
  if(finish&&look?.enabled)missing.push("live shader response");
  proof.look=look?.enabled?sha(JSON.stringify(look)):null;
  for(const rel of job.request.photos||[]){
    try{proof.refs.push(sha(readRefImage(work,rel).data))}
    catch{missing.push("attached reference");proof.refs.push(null)}
  }
  let rawBytes,finalBytes;
  try{
    const model=bytes(work,result.rel);
    if(sha(model)!==result.hash)throw Error();
    const rawPath=finish?result.result?.stages?.find(s=>s.stage==="assemble")?.output:result.rel;
    const rel=path.relative(work,path.resolve(work,rawPath));
    if(!/^[a-zA-Z0-9_. ~-]+\.glb$/.test(rel))throw Error();
    rawBytes=finish?bytes(work,rel):model;
    proof.raw=sha(rawBytes);
    proof.rawPath=rel;
    if(finish)finalBytes=model;
  }catch{missing.push("compiled model binding")}
  if(finish&&job.reviewHash&&proof.raw!==job.reviewHash)missing.push("reviewed clay binding");
  const geo=freshReport(work,"verify_geo.json",proof,proof.raw,bp,missing);
  const mech=freshReport(work,"verify_mech.json",proof,proof.raw,bp,missing);
  const tex=finish?freshReport(work,"verify_tex.json",proof,result.hash,bp,missing):null;
  const exported=finish&&proof.raw!==result.hash?freshReport(work,"verify_geo_final.json",proof,result.hash,bp,missing):geo;
  proof.native=!!(geo&&mech&&(!finish||tex)&&exported?.passed===true&&exported.p0_count===0&&exported.p1_count===0);
  if(!proof.native)missing.push("verified exported geometry and native reports");
  try{
    const image=readRefImage(work,result.photo).data;
    const entry=job.audit.findLast(v=>v.tool==="jolteon."+phase&&v.model===result.hash);
    if(entry?.image!==sha(image))throw Error();
    const {default:sharp}=await import("sharp");
    const {width,height}=await sharp(image,{limitInputPixels:1120*1120,failOn:"warning"}).metadata();
    if(![1024,1120].includes(width)||width!==height)throw Error();
    proof.overview=entry.image;
  }catch{missing.push("survey image binding")}
  const {cameras,views}=await details(job,result,phase,missing);
  for(const v of job.audit.slice(job.audit.findLastIndex(a=>a.tool==="jolteon."+phase&&a.model===result.hash)))
    if(v.tool==="detail.unavailable"&&v.phase===phase)missing.push("detail render · "+v.id);
  const recipe=read(work,"bake_config.json")||{};
  const prints=printEvidence(job,bp,recipe,missing);
  let photo;
  if(plan?.modality==="photo"){
    try{photo=await registeredPhoto(job)}catch{}
    if(!photo)missing.push("registered reference labels");
    else proof.mask=photo.maskHash;
  }
  const resolution=resolveTargets(bp,plan,job.brainReceipt);
  for(const pin of job.request.pins||[])if(pin?.part&&bp.parts.filter(p=>p.id===pin.part).length!==1)
    missing.push("pin target · "+pin.part);
  const vision=rawBytes?await inspectModel({rawBytes,finalBytes,recipe,bp,prints,targets:resolution.targets,links:resolution.links,
    photo,prior,signal:job.controller?.signal,registration:{work,bin:job.probeBin,rawPath:proof.rawPath,rawHash:proof.raw}
  }):{parts:[],contacts:[],missing:["mesh evidence"]};
  if(!rawBytes)for(const p of prints)delete p.bytes;
  const probe=vision.sourceProbe;
  if(probe){
    proof.registered=probe.identity;
    if(probe.summary.status==="unknown")missing.push("registered source comparison");
  }
  proof.valid=missing.length===0;
  proof.missing=missing;
  const assessment=assessCandidate({phase,hash:result.hash,bp,views,prints,proof,vision,detailCameras:cameras,
    plan,receipt:job.brainReceipt,scene:job.request.scope?.photoTarget==="scene",geo,tex,mech});
  assessment.review.diagnosis=diagnosePreview(assessment);
  if(probe)assessment.review.sourceProbe=probe.summary;
  bindPreview(assessment,bp,recipe,job);
  job.audit.push({tool:"brain.vision",phase,turn:job.turn,model:result.hash,source:proof.source,
    prior:prior?.evidence,manualReview:!!approved,evidence:assessment.evidence,coverage:assessment.review.coverage});
  return assessment;
}

// Revalidate the live baseline on both sides of an isolated compile. A
// reopened session must recompute fresh evidence in its new private root.
export function isCurrentPreview(job,result){
  try{
    const assessment=result.assessment;
    const {proof}=assessment,{work}=job;
    if(!proof.native||proof.model!==result.hash||assessment.hash!==result.hash||sha(bytes(work,result.rel))!==proof.model||
       sourceHash(work)!==proof.source||!proof.rawPath||sha(bytes(work,proof.rawPath))!==proof.raw)return false;
    if(JSON.stringify(probeIdentity(work))!==JSON.stringify(proof.registered??null))return false;
    const refs=job.request.photos||[];
    if(refs.length!==proof.refs.length||refs.some((rel,i)=>sha(readRefImage(work,rel).data)!==proof.refs[i]))return false;
    if(proof.overview&&sha(readRefImage(work,result.photo).data)!==proof.overview)return false;
    for(const file of files){
      if(file==="verify_tex.json"&&assessment.phase==="clay")continue;
      if(file==="verify_geo_final.json"&&(assessment.phase==="clay"||proof.model===proof.raw))continue;
      if(!proof.reportHashes[file]||sha(bytes(work,file))!==proof.reportHashes[file])return false;
    }
    for(const mark of assessment.marks)if(mark.map&&mark.source&&sha(bytes(work,mark.map))!==mark.source)return false;
    for(const camera of assessment.detailCameras){
      const d=result.details.find(v=>v.id===camera.id&&v.image===camera.image);
      if(!d||sha(readRefImage(work,d.rel).data)!==camera.image)return false;
    }
    return true;
  }catch{return false}
}

