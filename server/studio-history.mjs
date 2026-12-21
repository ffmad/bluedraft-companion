import fs from "node:fs";
import path from "node:path";
import {deflateSync,inflateSync} from "node:zlib";
import {randomUUID} from "node:crypto";
import {packSource} from "./iterations.mjs";
import {digest,projectSnapshot} from "./brain-authority.mjs";
import {localFile} from "./agent-source.mjs";
import {sourceHash,claySourceHash} from "./studio-vision.mjs";
import {projectLook,lookFile} from "@bluedraft/brain/shaders.mjs";

const ensure=ok=>{if(!ok)throw Error("This review no longer matches the current design.")};
export function studioHistory(root){
  const dir=id=>path.join(root,"versions-"+digest(id));
  const payload=(id,key)=>localFile(dir(id),key+".json");
  function put(id,record){
    fs.mkdirSync(dir(id),{recursive:true,mode:0o700});
    const data=Buffer.from(JSON.stringify(record)),key=digest(data),file=payload(id,key);
    if(!fs.existsSync(file)){
      const tmp=path.join(dir(id),randomUUID()+".tmp");
      fs.writeFileSync(tmp,data,{mode:0o600,flag:"wx"});
      fs.renameSync(tmp,file);
    }
    ensure(digest(fs.readFileSync(file))===key);
    return key;
  }
  function read(id,key){
    ensure(typeof key==="string"&&/^[a-f0-9]{64}$/.test(key));
    const data=fs.readFileSync(payload(id,key));
    ensure(digest(data)===key);
    const record=JSON.parse(data);
    ensure(record.id===id);
    return record;
  }
  async function archive(job,result){
    const look=localFile(job.work,lookFile);
    const pkg=await packSource({dir:job.work,tomlFile:job.root,
      look:fs.existsSync(look)?projectLook(JSON.parse(fs.readFileSync(look))):null});
    const assessment=result.assessment;
    const key=put(job.id,{id:job.id,runId:job.runId,model:result.hash,source:assessment.proof.source,
      evidence:assessment.evidence,phase:assessment.phase,pkg});
    const items=job.sourceHistory??=[];
    if(!items.some(x=>x.key===key))items.push({key,turn:job.turn,phase:assessment.phase});
    return key;
  }
  function capture(job,checked){
    const v=job.brainVision,ref=job.brainPlanOrigin,proof=job.finishEvidence.proof;
    const plan=v?.understanding?.component_plan,n=v?.width*v?.height;
    if(!checked||!job.brainOwner||!proof?.native||!plan?.revision||!plan.plan_digest||
       proof.plan!==plan.plan_digest||plan.source_digest!==v.rgbHash||!Number.isSafeInteger(n)||
       n<=0||n>16777216||v.mask?.length!==n||v.ids?.length!==n||
       !/^refs\/[^/\\]+\.(?:png|jpg|jpeg|webp)$/i.test(ref)||ref!==job.request.photos?.[0])return null;
    const raw=digest(fs.readFileSync(localFile(job.dir,ref)));
    if(raw!==proof.refs[0])return null;
    // Retain only the reviewed labels and their interpretation in private storage.
    // No raw pixels, feature vectors, model credentials, or unapproved donors.
    const labels=Buffer.alloc(n*2);
    for(let i=0;i<n;i++)labels.writeUInt16LE(v.ids[i],i*2);
    const u=v.understanding;
    return put(job.id,{id:job.id,ref,raw,n,rgb:v.rgbHash,owner:job.brainOwner,
      mask:deflateSync(Uint8Array.from(v.mask)).toString("base64"),
      ids:deflateSync(labels).toString("base64"),
      understanding:{component_plan:plan,subject_intent:u.subject_intent,subject_intent_needed:u.subject_intent_needed,
        parts:(u.parts||[]).map(({id,role,bbox_px})=>({id,role,bbox_px}))}});
  }
  function saveFinal(job,checked=false){
    const {id,runId,clayEvidence,finishEvidence,sourceHistory=[],pendingOutcomes=[]}=job;
    let sample=null;
    try{sample=capture(job,checked)}catch{job.warning+=" Reference labels unavailable for learning."}
    const bpPath=localFile(job.dir,"blueprint.json");
    const blueprintHash=fs.existsSync(bpPath)?digest(fs.readFileSync(bpPath)):null;
    const source=sourceHash(job.dir);
    const claySource=claySourceHash(job.dir);
    const key=put(id,{id,runId,model:finishEvidence.hash,blueprintHash,source,claySource,clayEvidence,finishEvidence,sourceHistory,pendingOutcomes,sample});
    const tmp=path.join(dir(id),randomUUID()+".tmp");
    fs.writeFileSync(tmp,key,{mode:0o600,flag:"wx"});
    fs.renameSync(tmp,payload(id,"head"));
    return key;
  }
  function current(project){
    const head=payload(project.id,"head");
    if(!fs.existsSync(head))return null;
    const record=read(project.id,fs.readFileSync(head,"utf8"));
    const snap=projectSnapshot(project);
    ensure(record.model===snap.hash);
    ensure(record.blueprintHash&&record.blueprintHash===snap.blueprintHash);
    ensure(record.source&&record.source===sourceHash(project.dir));
    return record;
  }
  function list(project){
    const record=current(project);
    return record?.sourceHistory.map(({key,turn,phase})=>({key,turn,phase}))||[];
  }
  async function restore(project,key,iterate,find,refresh){
    const record=current(project);
    ensure(record?.sourceHistory.some(row=>row.key===key));
    const snap=read(project.id,key);
    ensure(snap.runId===record.runId);
    const version=projectSnapshot(project).revision;
    const base=await packSource(project);
    const latest=find(project.id);
    ensure(latest&&projectSnapshot(latest).revision===version&&current(latest)?.runId===record.runId);
    const child=iterate(latest,{base,pkg:snap.pkg,label:"Restored "+snap.phase+" source",sourceOnly:true});
    // Preserve parent reference images and brief/evidence metadata on the new editable child
    // without modifying the parent directory.
    const refNames=Array.isArray(latest.refs)?latest.refs.map(r=>r?.name).filter(n=>typeof n==="string"&&!/^agent-/.test(n)&&/\.(png|jpe?g|webp)$/i.test(n)):[];
    const carry=["reference-intent.json","evidence.json",...refNames.map(n=>"refs/"+n)];
    let copiedRef=false;
    for(const rel of carry){
      const src=localFile(latest.dir,rel);
      if(!fs.lstatSync(src,{throwIfNoEntry:false})?.isFile())continue;
      const dst=localFile(child.dir,rel);
      if(fs.existsSync(dst))continue;
      fs.mkdirSync(path.dirname(dst),{recursive:true});
      fs.copyFileSync(src,dst,fs.constants.COPYFILE_EXCL);
      copiedRef=true;
    }
    if(copiedRef)refresh?.("refs");
    return {id:child.id};
  }
  function review(p){
    const r=current(p);
    if(!r?.sample)return null;
    const sample=read(p.id,r.sample);
    const mask=inflateSync(Buffer.from(sample.mask,"base64"),{maxOutputLength:sample.n});
    const labels=inflateSync(Buffer.from(sample.ids,"base64"),{maxOutputLength:sample.n*2});
    ensure(mask.length===sample.n&&labels.length===2*sample.n);
    const ids=new Uint16Array(sample.n);
    for(let i=0;i<ids.length;i++)ids[i]=labels.readUInt16LE(i*2);
    return {...sample,mask,ids,key:r.sample,model:r.model};
  }
  return {archive,saveFinal,current,list,restore,review};
}
